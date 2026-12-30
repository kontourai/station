import { isDeepStrictEqual } from 'node:util';
import type { SharedAnswerReviewThread } from '@kontourai/station-contracts/task-review';
import {
  isSharedAgentRequest,
  isSharedWithdrawalCommand,
  type SharedAgentRequest,
  type SharedAnswerDecisions,
  type SharedResultRef,
  type SharedThreadRef,
  type SharedWithdrawalCommand,
  type SharedWorkCapability,
  type SharedWorkRecord,
  type SharedWorkRefusalReply,
  TASK_ROOM_SHARED_CONTEXT_VERSION,
  TASK_ROOM_SHARED_RESULT_VERSION,
  TASK_ROOM_SHARED_WORK_VERSION,
} from '@kontourai/station-contracts/task-room-work';
import type { AgentService } from '../agents/agent-service.js';
import { captureSharedTaskStanding } from '../identity/shared-task-standing.js';
import type { TaskReviewStore } from '../orchestration/task-review-store.js';
import { inspectSharedAnswerReviewSelection } from './shared-answer-review-selection.js';
import type { TaskReviewModule } from './task-review-module.js';
import {
  reserveSharedTaskAgent,
  type SharedAgentBinding,
  validSharedAgentBinding,
} from './task-room-shared-admission.js';
import {
  digest,
  type RetainedSharedTurn,
  sharedWorkState,
} from './task-room-shared-placement.js';
import { resolveSharedTaskRoomResult } from './task-room-shared-result.js';

type Admission = Parameters<typeof reserveSharedTaskAgent>[0];
type Turn = RetainedSharedTurn<SharedAgentBinding>;
type Owners = Pick<
  Admission,
  | 'access'
  | 'owners'
  | 'work'
  | 'agents'
  | 'providers'
  | 'generations'
  | 'currentThread'
> & {
  enabled(): boolean;
  review?: {
    module: Pick<
      TaskReviewModule,
      'readSharedAnswer' | 'sharedCommentsStillOpen'
    >;
    current(): boolean;
  };
  decisions?: {
    store: Pick<TaskReviewStore, 'acceptSharedAnswer' | 'listAcceptedAnswers'>;
    current(): boolean;
  };
  catalog: Pick<AgentService, 'listAgents'>;
  localModels(signal: AbortSignal): Promise<ReadonlySet<string>>;
  bridge(): boolean;
  readBrief(
    request: Request,
    taskId: string,
  ): ReturnType<Admission['readBrief']>;
  /** An agent is given the Task's Plan as it stands. */
  planGiven?(taskId: string): void;
  resultAuthority(
    reference: SharedResultRef,
    binding: SharedAgentBinding,
    current: () => boolean,
  ): ReturnType<Admission['resultAuthority']>;
};

function record(turn: Turn): SharedWorkRecord {
  const { binding, intent, context, inputDigest } = turn.original;
  const { thread, actorId } = binding;
  return structuredClone({
    version: TASK_ROOM_SHARED_WORK_VERSION,
    projectId: thread.projectId,
    taskId: thread.taskId,
    taskCreatedAt: thread.taskCreatedAt,
    operationId: intent.operationId,
    requesterId: actorId,
    expectedActorId: actorId,
    agentId: intent.agentId,
    modelId: intent.modelId,
    inputDigest,
    context,
    thread,
    target: intent.target,
    state: sharedWorkState(turn),
  });
}

// Private per-request facade. Only an account and its original participating
// Device can recover the submitted context. Teammates read published answers
// through their own independently admitted room history.
export function sharedTaskRequester(
  sources: Owners,
  request: Request,
  taskId: string,
  expectedShareId: string,
) {
  if (!sources.enabled()) return;
  const standing = captureSharedTaskStanding(sources.owners, request);
  const admission = sources.access.admit(request, taskId, 'execute');
  if (
    !standing ||
    !admission ||
    standing.principalId !== admission.member.principal.id ||
    admission.shareId !== expectedShareId ||
    !standing.current()
  )
    return;
  const { scope, shareId, taskCreatedAt, member } = admission;
  const actorId = standing.principalId;
  const task = { projectId: scope.localProjectId, taskId, taskCreatedAt };
  const current = () => {
    const now = sources.access.admit(request, taskId, 'execute');
    return (
      sources.enabled() &&
      standing.current() &&
      now?.shareId === shareId &&
      now.taskCreatedAt === taskCreatedAt &&
      now.member.principal.id === actorId &&
      now.member.revision === member.revision &&
      isDeepStrictEqual(now.scope, scope)
    );
  };
  const belongs = (binding: SharedAgentBinding) =>
    binding.shareId === shareId &&
    isDeepStrictEqual(binding.scope, scope) &&
    binding.thread.taskId === taskId &&
    binding.thread.taskCreatedAt === taskCreatedAt;
  const owns = (binding: SharedAgentBinding) =>
    belongs(binding) &&
    binding.actorId === actorId &&
    binding.memberRevision === member.revision &&
    isDeepStrictEqual(binding.standing, standing.reference);
  const rows = () => sources.work.readSharedTurns(validSharedAgentBinding);
  const requestById = (id: string) =>
    rows()?.find(
      ({ original }) =>
        owns(original.binding) && original.intent.operationId === id,
    );
  const resultAuthority = (ref: SharedResultRef) => {
    if (!current()) return;
    const target = rows()?.find(
      ({ original, disposition }) =>
        belongs(original.binding) &&
        disposition?.kind === 'published' &&
        isDeepStrictEqual(disposition.reference, ref),
    );
    if (!target) return;
    return sources.resultAuthority(ref, target.original.binding, current);
  };
  const reviewScope = { ...task, shareId };
  const canApprove = () =>
    current() &&
    sources.decisions?.current() === true &&
    member.actions.includes('approve') &&
    sources.access.admit(request, taskId, 'approve')?.member.revision ===
      member.revision;
  const acknowledge = (operationId: string, replayed: boolean) => {
    const saved = requestById(operationId);
    if (!saved || !current()) return;
    return { kind: 'accepted' as const, record: record(saved), replayed };
  };
  return {
    current,
    actorId,
    shareId,
    async capabilities(): Promise<SharedWorkCapability | undefined> {
      if (!current()) return;
      const turns = rows();
      if (!turns) return;
      // Only advertise existing publications to this exact, current reader.
      // Missing permission, disabled hosts and empty rooms stay indistinguishable.
      const historyOnly = (): SharedWorkCapability | undefined => {
        if (
          !current() ||
          !turns.some(
            ({ original, disposition }) =>
              disposition?.kind === 'published' && belongs(original.binding),
          )
        )
          return;
        return {
          version: TASK_ROOM_SHARED_WORK_VERSION,
          kind: 'unavailable',
          reason: 'agent',
        };
      };
      const candidates = await sources.catalog.listAgents();
      const admitted = [];
      for (const { slug: agentId, execution, project } of candidates) {
        if (project !== scope.localProjectSlug || !execution?.sharedTurns)
          continue;
        const modelIds = [];
        let definitionFingerprint: string | undefined;
        for (const modelId of execution.sharedTurns.allowedModelIds) {
          if (!current()) return;
          const approval = await sources.access.inspectSharedAgent(
            request,
            {
              agents: sources.agents,
              providers: sources.providers,
              generations: sources.generations,
              captureStanding: () => standing,
            },
            {
              scope,
              shareId,
              taskId,
              taskCreatedAt,
              agentId,
              modelId,
              expectedActorId: actorId,
            },
          );
          if (!approval || !current()) continue;
          if (
            definitionFingerprint &&
            definitionFingerprint !== approval.definitionFingerprint
          )
            return;
          definitionFingerprint = approval.definitionFingerprint;
          modelIds.push(modelId);
        }
        if (definitionFingerprint)
          admitted.push({ agentId, modelIds, definitionFingerprint });
      }
      if (!admitted.length) return historyOnly();
      if (!current()) return;
      const installed = await sources.localModels(request.signal);
      const agents = admitted
        .map((agent) => ({
          ...agent,
          modelIds: agent.modelIds.filter((id) => installed.has(id)),
        }))
        .filter((agent) => agent.modelIds.length);
      if (!agents.length) return historyOnly();
      if (!current()) return;
      const context = await sources.readBrief(request, taskId);
      if (!context || !current()) return;
      return {
        version: TASK_ROOM_SHARED_WORK_VERSION,
        kind: 'available',
        contextVersion: TASK_ROOM_SHARED_CONTEXT_VERSION,
        resultVersion: TASK_ROOM_SHARED_RESULT_VERSION,
        mode: 'model-only',
        nextTurn: 'durable',
        definitionBinding: 'required',
        agents,
        context,
      };
    },
    publications() {
      if (!current()) return;
      const turns = rows();
      if (!turns || !current()) return;
      return turns.flatMap(({ original, disposition }) =>
        belongs(original.binding) && disposition?.kind === 'published'
          ? [
              {
                agentId: original.intent.agentId,
                modelId: original.intent.modelId,
                requesterId: original.binding.actorId,
                reference: structuredClone(disposition.reference),
              },
            ]
          : [],
      );
    },
    reviewedThreads(
      reference: SharedResultRef,
      threads: readonly SharedAnswerReviewThread[],
    ) {
      const turns = rows();
      if (!turns || !current() || !sources.review?.current()) return;
      return threads.map((thread) => {
        const agentReplies = turns.flatMap(
          ({ original: { binding, intent }, disposition }) => {
            if (
              disposition?.kind !== 'published' ||
              !intent.review ||
              !belongs(binding) ||
              !isDeepStrictEqual(intent.context.results[0], reference)
            )
              return [];
            const ordinals = intent.review
              .filter((item) => item.threadId === thread.threadId)
              .map((item) => item.ordinal);
            return ordinals.length
              ? [
                  {
                    agentId: intent.agentId,
                    requesterId: binding.actorId,
                    reference: disposition.reference,
                    ordinals,
                  },
                ]
              : [];
          },
        );
        return agentReplies.length ? { ...thread, agentReplies } : thread;
      });
    },
    list() {
      if (!current()) return;
      const turns = rows();
      if (!turns || !current()) return;
      return {
        version: TASK_ROOM_SHARED_WORK_VERSION,
        records: turns.filter((t) => owns(t.original.binding)).map(record),
      };
    },
    async submit(input: SharedAgentRequest) {
      if (
        !isSharedAgentRequest(input) ||
        input.expectedActorId !== actorId ||
        input.taskCreatedAt !== taskCreatedAt ||
        !current()
      )
        return;
      const intent = structuredClone(input);
      const { agentId, modelId, operationId, target } = intent;
      const turns = rows();
      if (!turns) return;
      // Address the operation by the same server-owned tuple on every retry.
      // A browser-provided conversation or private Session cannot start a thread.
      const id = digest({ task, shareId, actorId, operationId });
      const thread: SharedThreadRef =
        target.kind === 'new-thread'
          ? {
              ...task,
              conversationId: `shared-conversation:${id}`,
              originSessionId: `shared-session:${id}`,
            }
          : target.thread;
      if (
        target.kind === 'thread' &&
        !turns.some(
          ({ original }) =>
            belongs(original.binding) &&
            isDeepStrictEqual(original.binding.thread, thread),
        )
      )
        return;
      const reviewCurrent = () =>
        !intent.review || sources.review?.current() === true;
      if (!reviewCurrent()) return;
      // The journal reads fresh context only after ruling out an accepted
      // operation. A later resolution cannot invalidate an exact replay.
      let invalidSelection = false;
      const giveBrief = async () => {
        const brief = await sources.readBrief(request, taskId);
        if (brief) sources.planGiven?.(taskId);
        return brief;
      };
      const readBrief = async () => {
        if (!intent.review) return giveBrief();
        const reference = intent.context.results[0];
        const authority = reference && resultAuthority(reference);
        if (!sources.review || !reference || !authority) {
          invalidSelection = true;
          return;
        }
        const selected = await inspectSharedAnswerReviewSelection(
          sources.review.module,
          {
            reference,
            shareId,
            actorId,
            current: () => current() && reviewCurrent(),
            read: () => resolveSharedTaskRoomResult(reference, authority),
          },
          intent.review,
        );
        invalidSelection = !selected;
        if (selected?.kind !== 'open' || !reviewCurrent()) return;
        return giveBrief();
      };
      const accepted = await reserveSharedTaskAgent({
        access: sources.access,
        owners: sources.owners,
        work: sources.work,
        agents: sources.agents,
        providers: sources.providers,
        generations: sources.generations,
        currentThread: (target) =>
          reviewCurrent() && sources.currentThread(target),
        request,
        intent,
        thread,
        selection: {
          scope,
          taskId,
          taskCreatedAt,
          shareId,
          agentId,
          modelId,
          expectedActorId: actorId,
        },
        readBrief,
        resultAuthority,
      });
      if (invalidSelection || !reviewCurrent()) return;
      // Only the journal can distinguish a fresh refusal from a lost
      // acknowledgement. It checks for earlier acceptance under the same lock.
      if (
        accepted.kind === 'refused' &&
        (accepted.reason === 'context' ||
          accepted.reason === 'capacity' ||
          accepted.reason === 'thread' ||
          accepted.reason === 'definition') &&
        current()
      )
        return {
          version: TASK_ROOM_SHARED_WORK_VERSION,
          kind: 'not-sent',
          reason: accepted.reason,
          ...task,
          expectedActorId: actorId,
          operationId,
          inputDigest: digest(intent),
        } satisfies SharedWorkRefusalReply;
      if (accepted.kind !== 'reserved') return;
      sources.bridge();
      return acknowledge(operationId, accepted.replayed);
    },
    async withdraw(operationId: string, command: SharedWithdrawalCommand) {
      if (
        !isSharedWithdrawalCommand(command) ||
        command.expectedActorId !== actorId ||
        command.taskId !== taskId ||
        command.taskCreatedAt !== taskCreatedAt ||
        command.projectId !== task.projectId ||
        command.operationId !== operationId ||
        !current()
      )
        return;
      const saved = requestById(operationId);
      if (!saved || saved.original.inputDigest !== command.inputDigest) return;
      const outcome = await sources.work.advanceShared({
        command,
        validBinding: validSharedAgentBinding,
        current: (binding) => owns(binding) && current(),
        action: { kind: 'withdraw', actorId },
      });
      if (outcome.kind !== 'withdrawn') return;
      sources.bridge();
      return acknowledge(operationId, saved.disposition?.kind === 'withdrawn');
    },
    decisions(): SharedAnswerDecisions | undefined {
      if (!current() || !sources.decisions?.current()) return;
      const turns = rows();
      if (!turns) return;
      const accepted = sources.decisions.store
        .listAcceptedAnswers(reviewScope)
        .filter((item) =>
          turns.some(
            ({ original, disposition }) =>
              belongs(original.binding) &&
              disposition?.kind === 'published' &&
              isDeepStrictEqual(disposition.reference, item.reference),
          ),
        );
      return { canApprove: canApprove(), accepted };
    },
    async acceptAnswer(expectedActorId: string, reference: SharedResultRef) {
      const review = sources.decisions;
      if (!review || expectedActorId !== actorId || !canApprove()) return;
      const authority = resultAuthority(reference);
      if (
        !authority ||
        !(await resolveSharedTaskRoomResult(reference, authority))
      )
        return;
      const beforeCommit = () => canApprove() && !!authority.current();
      const decision = await sources.work.withSharedPublications(
        validSharedAgentBinding,
        (turns) => {
          if (!beforeCommit()) return;
          const thread = turns.filter(
            ({ original }) =>
              belongs(original.binding) &&
              original.binding.thread.conversationId ===
                reference.conversationId,
          );
          // A pending successor may have reached the room before its journal receipt.
          const latest = thread
            .reverse()
            .find(
              (turn) =>
                !turn.disposition || turn.disposition.kind === 'published',
            );
          if (
            latest?.disposition?.kind !== 'published' ||
            !isDeepStrictEqual(latest.disposition.reference, reference)
          )
            return;
          return review.store.acceptSharedAnswer({
            ...reviewScope,
            author: { kind: 'person', principalId: actorId },
            reference,
            beforeCommit,
          });
        },
      );
      return decision?.success && beforeCommit() ? decision.data : undefined;
    },
    async result(ref: SharedResultRef) {
      const reference = structuredClone(ref);
      const authority = resultAuthority(reference);
      if (!authority) return;
      const result = await resolveSharedTaskRoomResult(reference, authority);
      return current() ? result : undefined;
    },
  };
}
