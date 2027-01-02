import { createHash, randomUUID } from 'node:crypto';
import { mkdir } from 'node:fs/promises';
import { dirname } from 'node:path';
import type { PrincipalRef } from '@kontourai/station-contracts/principal';
import { isTaskRoomAttachments } from '@kontourai/station-contracts/project-task-room';
import { WORKTREE_UNAVAILABLE_CODE } from '@kontourai/station-contracts/provider-failure';
import {
  TASK_ROOM_CONTEXT_VERSION,
  TASK_ROOM_WORK_VERSION,
  type TaskRoomContextSnapshot,
  type TaskRoomWorkInput,
  type TaskRoomWorkList,
  type TaskRoomWorkOutcome,
  type TaskRoomWorkRecord,
} from '@kontourai/station-contracts/task-room-work';
import { PARALLEL_WRITER_REFUSED_CODE } from '@kontourai/station-contracts/workspace-isolation';
import { taskRoomModelOptionsDigest } from '@kontourai/station-sdk/client';
import { acquireFileMutationLockAsync } from '@kontourai/station-shared/lifecycle-events';
import {
  publishJsonFileWithOwnedLock,
  readJsonFile,
} from '../../domain/file-storage-helpers.js';
import type { ReceiverExecutionEffectAdmission } from '../orchestration/session-command-module.js';
import {
  conversationForAgent,
  type TaskConversation,
} from './conversation-for-agent.js';
import {
  formatTaskRoomPrompt,
  validTaskRoomContext,
} from './task-room-context.js';
import {
  checkedStore,
  fitsOneTask,
  journalBytes,
  MAX_BYTES,
  MAX_REQUESTS,
  MAX_TASK_REQUESTS,
  type ReplyContext,
  SHARED_STORE_VERSION,
  type Store,
  type StoredRecord,
  TaskRequestFiles,
  TaskRoomWorkUnavailableError,
  validText,
} from './task-room-request-store.js';
import {
  advanceSharedTurn,
  type RetainedSharedTurn,
  type SharedAdvanceOutcome,
  type SharedAdvanceRequest,
  type SharedTransition,
} from './task-room-shared-placement.js';
import {
  prepareSharedReservation,
  restoreSharedJournal,
  type SharedReservationBinding,
  type SharedReservationOutcome,
  type SharedReservationRequest,
  sharedReservationRow,
} from './task-room-shared-reservation.js';

export type TaskRoomWorkScope = {
  projectId: string;
  projectSlug: string;
  roomProjectId: string;
  taskCreatedAt: string;
  requesterId: string;
};
export type TaskRoomInvocationAdmission = ReceiverExecutionEffectAdmission & {
  readonly expectedSessionId?: string;
  readonly clientTurnId?: string;
  readonly releasePublication?: () => void;
  readonly appendix?: string;
  readonly includesPlan?: boolean;
  readonly delivered?: () => Promise<void>;
  readonly roomBinding: { readonly projectId: string; readonly taskId: string };
};
type Scope = TaskRoomWorkScope;
/** What Station knows about a start that failed. */
export interface TaskRoomStartFailures {
  /** False only when no message of this Session can have reached the agent. */
  mayHaveReachedAgent(sessionId: string): boolean;
  log(message: string, meta: Record<string, unknown>): void;
}
/** A start that surely never reached the agent, before the route names a Task. */
export type TaskRoomWorkSubmission =
  | TaskRoomWorkOutcome
  | {
      kind: 'refused';
      reason: 'folder-busy';
      busySessionIds: readonly string[];
    };
/**
 * The Task a busy Session works for, named only to a requester who could open
 * that Task's room themselves.
 */
export function busyTaskReader(deps: {
  taskOfSession(sessionId: string): string | undefined;
  authorize(
    taskId: string,
    request: Request,
    principal: PrincipalRef,
  ): Promise<unknown>;
  readTask(taskId: string): { id: string; title: string } | null | undefined;
}) {
  return async (
    sessionIds: readonly string[],
    request: Request,
    principal: PrincipalRef,
  ): Promise<{ id: string; title: string } | undefined> => {
    for (const sessionId of sessionIds) {
      const taskId = deps.taskOfSession(sessionId);
      if (!taskId || !(await deps.authorize(taskId, request, principal)))
        continue;
      const task = deps.readTask(taskId);
      if (task) return { id: task.id, title: task.title };
    }
    return undefined;
  };
}
export class TaskRoomWorkAuthorityChangedError extends Error {}

/**
 * An error and its causes for the log: class, code and the functions it came
 * from. Never the message, which can hold a path or the person's words.
 */
function errorTrail(error: unknown) {
  const trail: { name: string; code?: string; at: string[] }[] = [];
  for (
    let current = error;
    current instanceof Error && trail.length < 4;
    current = current.cause
  ) {
    const code = (current as { code?: unknown }).code;
    trail.push({
      name: current.name,
      ...(typeof code === 'string' || typeof code === 'number'
        ? { code: String(code) }
        : {}),
      at: [
        ...(current.stack ?? '').matchAll(/^\s+at (?:async )?([\w.$<>]+) \(/gm),
      ]
        .slice(0, 5)
        .map((match) => match[1]!),
    });
  }
  return trail;
}

function mayHaveStarted(error: unknown): boolean {
  for (
    let current = error, depth = 0;
    current instanceof Error && depth < 4;
    current = current.cause, depth += 1
  )
    if ((current as { outcome?: unknown }).outcome === 'indeterminate')
      return true;
  return false;
}

function notStarted(
  error: unknown,
): Extract<TaskRoomWorkSubmission, { kind: 'refused' }> {
  for (
    let current = error, depth = 0;
    current instanceof Error && depth < 4;
    current = current.cause, depth += 1
  ) {
    const { code, activeWriters } = current as {
      code?: unknown;
      activeWriters?: unknown;
    };
    if (code === PARALLEL_WRITER_REFUSED_CODE)
      return {
        kind: 'refused',
        reason: 'folder-busy',
        busySessionIds: Array.isArray(activeWriters) ? activeWriters : [],
      };
    if (code === WORKTREE_UNAVAILABLE_CODE)
      return { kind: 'refused', reason: 'own-copy' };
  }
  return { kind: 'refused', reason: 'not-started' };
}

// The version digest also covers the document revision. Compare the words
// actually sent so an identical save does not repeat the Plan.
function textKey(context: TaskRoomContextSnapshot) {
  return createHash('sha256')
    .update(formatTaskRoomPrompt('', context))
    .digest('hex');
}

function publishedRecord(record: StoredRecord): TaskRoomWorkRecord {
  const {
    ownerId,
    throughSeq: _throughSeq,
    replyAdmissions: _replyAdmissions,
    ...view
  } = record;
  return { ...view, requesterId: requesterDisplayId(record.taskId, ownerId) };
}

function requesterDisplayId(taskId: string, ownerId: string): string {
  return `task-room-requester:${createHash('sha256')
    .update(JSON.stringify([taskId, ownerId]))
    .digest('hex')
    .slice(0, 24)}`;
}

export class TaskRoomWorkModule {
  /** What was starting before this Station began is not starting any more. */
  private readonly openedAt = Date.now();
  private readonly requests: TaskRequestFiles;

  /** `file` keeps guests' requests; each Task has its own beside it. */
  constructor(
    private readonly file: string,
    private readonly failures?: TaskRoomStartFailures,
  ) {
    this.requests = new TaskRequestFiles(file);
  }

  async readPublicationRequests(input: {
    taskId: string;
    projectId: string;
    taskCreatedAt: string;
    roomProjectId: string;
    readBinding: (
      sessionId: string,
    ) => { projectId: string; taskId: string } | undefined;
  }): Promise<readonly StoredRecord[]> {
    return this.readPublicationRequestsForTasks({
      tasks: [input],
      readBinding: input.readBinding,
    });
  }

  /** Private publication lookup; callers must verify the durable session/room binding. */
  async readPublicationRequestsForTasks(input: {
    tasks: readonly {
      taskId: string;
      projectId: string;
      taskCreatedAt: string;
      roomProjectId: string;
    }[];
    readBinding: (
      sessionId: string,
    ) => { projectId: string; taskId: string } | undefined;
  }): Promise<readonly StoredRecord[]> {
    const scopes = new Map(input.tasks.map((task) => [task.taskId, task]));
    const records = await this.requests.readMany([...scopes.keys()]);
    return records.filter((record) => {
      const scope = scopes.get(record.taskId);
      if (
        !scope ||
        record.taskId !== scope.taskId ||
        record.projectId !== scope.projectId ||
        record.taskCreatedAt !== scope.taskCreatedAt ||
        record.state === 'refused'
      )
        return false;
      const binding = input.readBinding(record.sessionId);
      return (
        binding?.projectId === scope.roomProjectId &&
        binding.taskId === scope.taskId
      );
    });
  }

  /** Private server admissions; never included in the browser request journal. */
  async admitReply(input: {
    taskId: string;
    sessionId: string;
    operationId: string;
    scope: Scope;
    context?: TaskRoomContextSnapshot;
    conversation?: TaskConversation;
  }): Promise<{
    clientTurnId: string;
    appendix: string;
    includesPlan: boolean;
    includesHistory: boolean;
  }> {
    let admitted:
      | {
          clientTurnId: string;
          appendix: string;
          includesPlan: boolean;
          includesHistory: boolean;
        }
      | undefined;
    await this.requests.mutate(input.taskId, (records) => {
      const record = records.find(
        (record) =>
          record.sessionId === input.sessionId &&
          record.taskId === input.taskId &&
          record.projectId === input.scope.projectId &&
          record.taskCreatedAt === input.scope.taskCreatedAt &&
          record.state !== 'refused',
      );
      if (!record)
        throw new TaskRoomWorkAuthorityChangedError(
          'Room reply request changed.',
        );
      record.replyAdmissions ??= [];
      const admissions = record.replyAdmissions;
      const existing = admissions.find(
        (entry) =>
          entry.operationId === input.operationId &&
          entry.requesterId === input.scope.requesterId,
      );
      if (existing) {
        // Legacy admissions did not pin the appended text. Keep the old
        // provider key so a different payload is refused, never resubmitted.
        if (
          existing.extra !== undefined &&
          !!existing.extra !== !!input.context
        )
          throw Object.assign(
            new Error('This reply already used another context choice.'),
            { code: 'client_turn_input_conflict' },
          );
        if (existing.extra?.includesHistory && !input.conversation)
          throw new TaskRoomWorkAuthorityChangedError(
            'Task history access changed.',
          );
        admitted = {
          clientTurnId: existing.clientTurnId,
          includesHistory: !!existing.extra?.includesHistory,
          includesPlan:
            existing.extra === undefined
              ? !!input.context
              : !!existing.extra?.includesPlan,
          appendix:
            existing.extra === undefined && input.context
              ? formatTaskRoomPrompt('', input.context)
              : (existing.extra?.appendix ?? ''),
        };
        return records;
      }
      if (admissions.length >= MAX_TASK_REQUESTS)
        throw new TaskRoomWorkUnavailableError(
          'Room reply admission limit reached.',
        );
      let extra: ReplyContext | null = null;
      if (input.context) {
        const last = [...admissions]
          .reverse()
          .find((entry) => entry.extra?.delivered)?.extra;
        const previous =
          last?.textKey ??
          (record.state === 'dispatched' &&
            record.context &&
            textKey(record.context));
        const key = textKey(input.context);
        const through =
          last?.throughSeq ??
          (record.state === 'dispatched' ? (record.throughSeq ?? 0) : 0);
        const history = conversationForAgent(
          input.conversation,
          through,
          input.sessionId,
        );
        const plan =
          key === previous ? '' : formatTaskRoomPrompt('', input.context);
        extra = {
          textKey: key,
          throughSeq: Math.max(through, input.conversation?.throughSeq ?? 0),
          appendix: history ? plan + '\n\n' + history : plan,
          includesPlan: !!plan,
          includesHistory: !!history,
          delivered: false,
        };
      }
      const clientTurnId = `room-reply:${randomUUID()}`;
      admissions.push({
        operationId: input.operationId,
        requesterId: input.scope.requesterId,
        clientTurnId,
        extra,
      });
      admitted = {
        clientTurnId,
        appendix: extra?.appendix ?? '',
        includesPlan: !!extra?.includesPlan,
        includesHistory: !!extra?.includesHistory,
      };
      return records;
    });
    if (!admitted)
      throw new TaskRoomWorkUnavailableError(
        'Room reply admission is unavailable.',
      );
    return admitted;
  }

  async replyDelivered(
    taskId: string,
    sessionId: string,
    clientTurnId: string,
  ) {
    await this.requests.mutate(taskId, (records) => {
      const receipt = records
        .find((record) => record.sessionId === sessionId)
        ?.replyAdmissions?.find((entry) => entry.clientTurnId === clientTurnId);
      if (receipt?.extra) receipt.extra.delivered = true;
      return records;
    });
  }

  async readReplyAdmissions(
    taskId: string,
    sessionId: string,
  ): Promise<readonly string[]> {
    const record = (await this.requests.read(taskId)).find(
      (record) => record.sessionId === sessionId,
    );
    return record?.replyAdmissions?.map((entry) => entry.clientTurnId) ?? [];
  }

  async list(
    taskId: string,
    authorize: () => Promise<Scope | undefined>,
  ): Promise<TaskRoomWorkList> {
    const scope = await authorize();
    if (!scope) return { kind: 'refused' };
    const records = await this.requests.read(taskId);
    const current = await authorize();
    if (
      !current ||
      current.projectId !== scope.projectId ||
      current.roomProjectId !== scope.roomProjectId ||
      current.projectSlug !== scope.projectSlug ||
      current.taskCreatedAt !== scope.taskCreatedAt ||
      current.requesterId !== scope.requesterId
    )
      return { kind: 'refused' };
    return {
      kind: 'available',
      records: records
        .filter(
          (r) =>
            r.taskId === taskId &&
            r.projectId === scope.projectId &&
            r.taskCreatedAt === scope.taskCreatedAt,
        )
        .map((r) => {
          const record = publishedRecord(r);
          // Station stopped before the start was answered. It may have begun.
          return record.state === 'starting' &&
            Date.parse(record.createdAt) < this.openedAt
            ? { ...record, state: 'indeterminate' as const }
            : record;
        }),
    };
  }

  /** Internal recovery snapshot only. Placement and withdrawal re-read under
   * the journal lock. A snapshot alone cannot authorize a claim or a send. */
  readSharedTurns<B extends SharedReservationBinding>(
    validBinding: SharedReservationRequest<B>['validBinding'],
  ) {
    const store = checkedStore(
      readJsonFile(
        this.file,
        { version: TASK_ROOM_WORK_VERSION, records: [] },
        { maxBytes: MAX_BYTES, label: 'Task room agent requests' },
      ),
    );
    return restoreSharedJournal({ validBinding }, store.shared ?? []);
  }

  /** Private reservation only. No inbox handoff, execution or public acknowledgement. */
  async reserveShared<B extends SharedReservationBinding>(
    request: SharedReservationRequest<B>,
  ): Promise<SharedReservationOutcome<B>> {
    const { task, actorId, intent } = request;
    const captured = structuredClone({ task, actorId, intent });
    return this.changeShared<SharedReservationOutcome<B>>(
      async (rows, full) => {
        const turns = restoreSharedJournal(request, rows);
        if (!turns) return { outcome: { kind: 'unconfirmed' } };
        const outcome = await prepareSharedReservation(
          request,
          captured,
          turns,
          full,
        );
        if (outcome.kind !== 'reserved') return { outcome };
        const { binding, intent } = outcome;
        const appended = outcome.replayed
          ? undefined
          : sharedReservationRow(outcome);
        if (appended) {
          const projectRows = rows.filter(
            (_, i) =>
              turns[i].original.binding.thread.projectId ===
              binding.thread.projectId,
          );
          // Keep one Project from filling the entire shared allowance.
          if (
            projectRows.length >= MAX_REQUESTS / 4 ||
            journalBytes({ shared: [...projectRows, appended] }) > MAX_BYTES / 4
          )
            return { outcome: { kind: 'refused', reason: 'capacity' } };
        }
        return {
          outcome,
          current: () =>
            request.current(
              structuredClone(binding),
              structuredClone(intent),
            ) === true,
          ...(appended ? { rows: [...rows, appended] } : {}),
        };
      },
      { kind: 'refused', reason: 'access' },
      { kind: 'refused', reason: 'capacity' },
    );
  }

  /** A winning dispatch receipt leaves the lock before the caller can start inference. */
  async advanceShared<B extends SharedReservationBinding>(
    request: SharedAdvanceRequest<B>,
  ): Promise<SharedAdvanceOutcome<B>> {
    const command = structuredClone(request.command);
    const action = { ...request.action };
    if (action.kind === 'settle')
      action.publication = structuredClone(action.publication);
    return this.changeShared<SharedAdvanceOutcome<B>>(
      async (rows) => {
        const turns = restoreSharedJournal(request, rows);
        if (!turns) return { outcome: { kind: 'unconfirmed' } };
        return advanceSharedTurn(
          {
            command,
            action,
            validBinding: request.validBinding,
            current: request.current.bind(request),
          },
          turns,
          rows,
        );
      },
      { kind: 'denied', reason: 'access' },
      { kind: 'unconfirmed' },
    );
  }

  /** Serialize the review commit with reservation and publication of newer turns. */
  async withSharedPublications<B extends SharedReservationBinding, T>(
    validBinding: SharedReservationRequest<B>['validBinding'],
    commit: (turns: readonly RetainedSharedTurn<B>[]) => T,
  ) {
    const release = await acquireFileMutationLockAsync(`${this.file}.mutation`);
    try {
      const turns = this.readSharedTurns(validBinding);
      if (turns) return commit(turns);
    } finally {
      await release();
    }
  }

  private async changeShared<T>(
    transition: (
      rows: readonly unknown[],
      full: boolean,
    ) => Promise<SharedTransition<T>>,
    lostAccess: T,
    capacity: T,
  ): Promise<T | { kind: 'unconfirmed' }> {
    const denied = new TaskRoomWorkAuthorityChangedError();
    try {
      await this.requests.ready();
      await mkdir(dirname(this.file), { recursive: true, mode: 0o700 });
      const release = await acquireFileMutationLockAsync(
        `${this.file}.mutation`,
      );
      let decision: SharedTransition<T>;
      try {
        const limits = {
          maxBytes: MAX_BYTES,
          label: 'Task room agent requests',
        };
        const store = checkedStore(
          readJsonFile(
            this.file,
            { version: TASK_ROOM_WORK_VERSION, records: [] },
            limits,
          ),
        );
        const shared = store.shared ?? [];
        decision = await transition(
          shared,
          store.records.length + 2 * (shared.length + 1) > MAX_REQUESTS,
        );
        if (decision.rows) {
          const next: Store = {
            ...store,
            version: SHARED_STORE_VERSION,
            shared: [...decision.rows],
          };
          // New shared work may consume half the capacity left by personal
          // requests. Personal submissions can still use all free space.
          const bytes = journalBytes(next);
          if (bytes > MAX_BYTES) return capacity;
          if (decision.rows.length > shared.length) {
            const sharedBytes = journalBytes({ shared: next.shared });
            if (bytes + sharedBytes > MAX_BYTES) return capacity;
          }
          await publishJsonFileWithOwnedLock(this.file, next, {
            ...limits,
            assertCurrent() {
              if (!decision.current?.()) throw denied;
            },
          });
        }
      } finally {
        await release();
      }
      if (decision.current && !decision.current())
        return { kind: 'unconfirmed' };
      return decision.outcome;
    } catch (error) {
      // A lost acknowledgement or a failed recheck after durable replay cannot prove absence.
      if (error === denied) return lostAccess;
      return { kind: 'unconfirmed' };
    }
  }

  async submit(
    taskId: string,
    requesterId: string,
    input: TaskRoomWorkInput,
    authorize: () => Promise<Scope | undefined>,
    start: (
      sessionId: string,
      scope: Scope,
      recheck: () => Promise<void>,
      context?: TaskRoomContextSnapshot,
      history?: string,
    ) => Promise<{ sessionId: string }>,
    resolveContext?: () => Promise<TaskRoomContextSnapshot | undefined>,
    beforeReserve?: () => Promise<void>,
    readConversation?: () => Promise<TaskConversation | undefined>,
  ): Promise<TaskRoomWorkSubmission> {
    input = structuredClone(input);
    if (
      ![taskId, requesterId, input.operationId, input.agentId].every((v) =>
        validText(v, 160),
      ) ||
      (input.attachments !== undefined &&
        !isTaskRoomAttachments(input.attachments)) ||
      !validText(input.prompt, 12_000) ||
      (input.executionAgentId !== undefined &&
        !validText(input.executionAgentId, 64)) ||
      (input.context !== undefined &&
        (input.context.version !== TASK_ROOM_CONTEXT_VERSION ||
          !/^[0-9a-f]{64}$/.test(input.context.digest)))
    )
      return { kind: 'refused', reason: 'input' };
    if (
      input.model?.override !== undefined &&
      !validText(input.model.override, 512)
    )
      return { kind: 'refused', reason: 'input' };
    if (
      input.expectedDefinitionFingerprint !== undefined &&
      (!input.executionAgentId ||
        !/^sha256:[0-9a-f]{64}$/.test(input.expectedDefinitionFingerprint))
    )
      return { kind: 'refused', reason: 'input' };
    const modelId = input.model?.override?.trim() || undefined;
    const modelOptionsDigest =
      input.model?.options === undefined
        ? undefined
        : await taskRoomModelOptionsDigest(input.model.options);
    const scope = await authorize();
    if (!scope || scope.requesterId !== requesterId)
      return { kind: 'refused', reason: 'access' };
    let selected: TaskRoomWorkOutcome | undefined;
    let captured: TaskRoomContextSnapshot | undefined;
    let conversation: TaskConversation | undefined;
    await this.requests.mutate(
      taskId,
      (records) => {
        const existing = records.find(
          (r) =>
            r.taskId === taskId &&
            r.ownerId === requesterId &&
            r.operationId === input.operationId,
        );
        if (existing) {
          selected =
            existing.projectId !== scope.projectId ||
            existing.taskCreatedAt !== scope.taskCreatedAt ||
            existing.agentId !== input.agentId ||
            existing.executionAgentId !== input.executionAgentId ||
            existing.expectedDefinitionFingerprint !==
              input.expectedDefinitionFingerprint ||
            existing.modelId !== modelId ||
            existing.modelOptionsDigest !== modelOptionsDigest ||
            (existing.attachments ?? []).length !==
              (input.attachments ?? []).length ||
            (existing.attachments ?? []).some((attachment, index) => {
              const other = input.attachments?.[index];
              return (
                !other ||
                attachment.id !== other.id ||
                attachment.kind !== other.kind ||
                attachment.name !== other.name ||
                attachment.mimeType !== other.mimeType ||
                attachment.size !== other.size
              );
            }) ||
            existing.prompt !== input.prompt ||
            existing.context?.digest !== input.context?.digest
              ? { kind: 'refused', reason: 'conflict' }
              : {
                  kind: 'recorded',
                  record: publishedRecord(existing),
                  replayed: true,
                };
          return records;
        }
        if (
          input.context &&
          (!captured ||
            captured.digest !== input.context.digest ||
            !validTaskRoomContext(captured, {
              taskId,
              projectId: scope.projectId,
              taskCreatedAt: scope.taskCreatedAt,
            }))
        ) {
          selected = { kind: 'refused', reason: 'context' };
          return records;
        }
        const record: StoredRecord = {
          version: TASK_ROOM_WORK_VERSION,
          taskId,
          projectId: scope.projectId,
          taskCreatedAt: scope.taskCreatedAt,
          operationId: input.operationId,
          ownerId: requesterId,
          agentId: input.agentId,
          ...(input.executionAgentId
            ? { executionAgentId: input.executionAgentId }
            : {}),
          ...(input.expectedDefinitionFingerprint
            ? {
                expectedDefinitionFingerprint:
                  input.expectedDefinitionFingerprint,
              }
            : {}),
          ...(modelId ? { modelId } : {}),
          ...(modelOptionsDigest ? { modelOptionsDigest } : {}),
          prompt: input.prompt,
          ...(input.attachments?.length
            ? { attachments: structuredClone(input.attachments) }
            : {}),
          sessionId: `task:${randomUUID()}`,
          createdAt: new Date().toISOString(),
          state: 'starting',
          ...(conversation ? { throughSeq: conversation.throughSeq } : {}),
          ...(captured ? { context: Object.freeze({ ...captured }) } : {}),
        };
        const next = [...records, record];
        if (!fitsOneTask(next)) {
          selected = { kind: 'refused', reason: 'capacity' };
          return records;
        }
        selected = {
          kind: 'recorded',
          record: publishedRecord(record),
          replayed: false,
        };
        return next;
      },
      async (records) => {
        const existing = records.some(
          (record) =>
            record.taskId === taskId &&
            record.ownerId === requesterId &&
            record.operationId === input.operationId,
        );
        if (existing) return;
        if (input.context) {
          captured = await resolveContext?.();
          if (captured && captured.digest === input.context.digest)
            conversation = await readConversation?.();
        }
        await beforeReserve?.();
      },
    );
    if (!selected)
      throw new TaskRoomWorkUnavailableError('Agent request was not recorded.');
    const current = await authorize();
    if (
      !current ||
      current.projectId !== scope.projectId ||
      current.roomProjectId !== scope.roomProjectId ||
      current.projectSlug !== scope.projectSlug ||
      current.taskCreatedAt !== scope.taskCreatedAt ||
      current.requesterId !== scope.requesterId
    ) {
      if (selected.kind === 'recorded' && !selected.replayed)
        await this.settle(selected.record, 'refused');
      return { kind: 'refused', reason: 'access' };
    }
    if (selected.kind === 'refused' || selected.replayed) return selected;
    const record = selected.record;
    let state: TaskRoomWorkRecord['state'] = 'indeterminate';
    let refusal: TaskRoomWorkSubmission | undefined;
    try {
      const started = await start(
        record.sessionId,
        current,
        async () => {
          const effectScope = await authorize();
          if (
            !effectScope ||
            effectScope.projectId !== scope.projectId ||
            effectScope.roomProjectId !== scope.roomProjectId ||
            effectScope.projectSlug !== scope.projectSlug ||
            effectScope.taskCreatedAt !== scope.taskCreatedAt ||
            effectScope.requesterId !== scope.requesterId
          )
            throw new TaskRoomWorkAuthorityChangedError(
              'Task authority changed before agent invocation.',
            );
        },
        record.context,
        conversationForAgent(conversation),
      );
      if (started.sessionId === record.sessionId) state = 'dispatched';
    } catch (error) {
      // Only what may have started work stays uncertain, and is never replayed.
      if (
        this.failures &&
        !mayHaveStarted(error) &&
        !this.failures.mayHaveReachedAgent(record.sessionId)
      ) {
        state = 'refused';
        refusal = notStarted(error);
      }
      this.failures?.log('Task agent request did not start', {
        sessionId: record.sessionId,
        state,
        ...(refusal?.kind === 'refused' ? { reason: refusal.reason } : {}),
        errors: errorTrail(error),
      });
    }
    const settled = await this.settle(record, state);
    const delivery = await authorize();
    if (
      !delivery ||
      delivery.projectId !== scope.projectId ||
      delivery.roomProjectId !== scope.roomProjectId ||
      delivery.projectSlug !== scope.projectSlug ||
      delivery.taskCreatedAt !== scope.taskCreatedAt ||
      delivery.requesterId !== scope.requesterId
    )
      return { kind: 'refused', reason: 'access' };
    return refusal ?? { kind: 'recorded', record: settled, replayed: false };
  }

  private async settle(
    record: TaskRoomWorkRecord,
    state: TaskRoomWorkRecord['state'],
  ): Promise<TaskRoomWorkRecord> {
    const settled = { ...record, state };
    await this.requests.mutate(record.taskId, (records) => {
      const previous = records.find((r) => r.sessionId === record.sessionId);
      if (
        !previous ||
        previous.taskId !== record.taskId ||
        previous.projectId !== record.projectId ||
        previous.taskCreatedAt !== record.taskCreatedAt ||
        requesterDisplayId(previous.taskId, previous.ownerId) !==
          record.requesterId ||
        previous.operationId !== record.operationId ||
        previous.agentId !== record.agentId ||
        previous.executionAgentId !== record.executionAgentId ||
        previous.expectedDefinitionFingerprint !==
          record.expectedDefinitionFingerprint ||
        previous.modelId !== record.modelId ||
        previous.modelOptionsDigest !== record.modelOptionsDigest ||
        JSON.stringify(previous.attachments ?? []) !==
          JSON.stringify(record.attachments ?? []) ||
        previous.prompt !== record.prompt ||
        previous.context?.digest !== record.context?.digest ||
        previous.createdAt !== record.createdAt
      )
        throw new TaskRoomWorkUnavailableError(
          'Agent request identity changed before settlement.',
        );
      return records.map((r) =>
        r.sessionId === record.sessionId ? { ...r, state } : r,
      );
    });
    return settled;
  }
}
