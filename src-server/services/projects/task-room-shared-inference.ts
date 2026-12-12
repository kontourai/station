import { isDeepStrictEqual } from 'node:util';
import {
  type SharedResultRef,
  type SharedWithdrawalCommand,
  TASK_ROOM_SHARED_WORK_VERSION,
} from '@kontourai/station-contracts/task-room-work';
import {
  fitsSharedOllamaTurn,
  generateSharedOllamaText,
} from '../../runtime/frameworks/shared-ollama.js';
import { PROJECT_TASK_ROOM_LIMITS } from '../orchestration/project-task-room-history.js';
import { selectSharedAnswerReviewText } from './shared-answer-review-selection.js';
import {
  recoverSharedAgentApproval,
  type SharedAgentBinding,
  validSharedAgentBinding,
} from './task-room-shared-admission.js';
import type {
  SharedAdvanceOutcome,
  SharedAdvanceRequest,
} from './task-room-shared-placement.js';
import type { SharedOriginal } from './task-room-shared-reservation.js';
import {
  resolveSharedTaskRoomResult,
  type SharedResultReadAuthority,
} from './task-room-shared-result.js';
import type { sharedTaskRequester } from './task-room-shared-service.js';
import type { TaskRoomWorkModule } from './task-room-work-module.js';

type Original = SharedOriginal<SharedAgentBinding>;
type Outcome = SharedAdvanceOutcome<SharedAgentBinding>;
type Receiver = Parameters<typeof recoverSharedAgentApproval>[0] & {
  work: TaskRoomWorkModule;
  review?: Parameters<typeof sharedTaskRequester>[0]['review'];
  signal: AbortSignal;
  localModels(signal: AbortSignal): Promise<ReadonlySet<string>>;
  resultAuthority(
    reference: SharedResultRef,
    binding: SharedAgentBinding,
    current: () => boolean,
  ): SharedResultReadAuthority | undefined;
  /** The inbox owner must conditionally claim its exact expected queued row.
   * A lost race gives no permission to dispatch or to publish. */
  claim(
    command: SharedWithdrawalCommand,
    inferenceDigest: string,
    current: () => boolean,
  ): Promise<
    | {
        readonly sessionId: string;
        readonly turnId: string;
        onDispatched?(): void;
        current(): boolean;
        publish(
          markdown: string,
          current: () => boolean,
        ): Promise<SharedResultRef | undefined>;
      }
    | undefined
  >;
};

export function sharedTurnCommand({
  binding,
  intent,
  inputDigest,
}: Original): SharedWithdrawalCommand {
  const { taskId, projectId, taskCreatedAt } = binding.thread;
  return {
    version: TASK_ROOM_SHARED_WORK_VERSION,
    expectedActorId: binding.actorId,
    projectId,
    taskId,
    taskCreatedAt,
    operationId: intent.operationId,
    inputDigest,
  };
}

// Keep user-controlled context in the user message. Never construct a system
// instruction, load private conversation history or expand an attachment here.
function modelTurn(
  placed: Extract<Outcome, { kind: 'prepared' }>,
  instructions: string,
  selectedComments?: string,
) {
  const { context, intent } = placed.original;
  const { title, description, text } = context.brief;
  return {
    instructions,
    modelId: intent.modelId,
    messages: [
      ...placed.history.map((answer) => ({
        role: 'assistant' as const,
        content: answer.markdown,
      })),
      {
        role: 'user' as const,
        content: JSON.stringify({
          brief: { title, description, text },
          selectedAnswers: context.results.map((answer) => answer.markdown),
          ...(selectedComments && { selectedComments }),
          request: intent.prompt,
        }),
      },
    ],
  };
}

// The room owns both the string and serialized body limits. Only this visible
// prefix, including its notice, is eligible for settlement or later context.
function publishedText(answer: string) {
  const fits = (text: string) =>
    Buffer.byteLength(text) <= PROJECT_TASK_ROOM_LIMITS.stringBytes &&
    Buffer.byteLength(JSON.stringify({ kind: 'human-message', text })) <=
      PROJECT_TASK_ROOM_LIMITS.bodyBytes;
  if (fits(answer)) return answer;
  const notice = '\n\n_Answer shortened for the room._';
  const points = Array.from(answer);
  let left = 0;
  let right = points.length;
  while (left < right) {
    const count = Math.ceil((left + right) / 2);
    if (fits(points.slice(0, count).join('') + notice)) left = count;
    else right = count - 1;
  }
  return points.slice(0, left).join('') + notice;
}

// Private receiver. No member request can supply a claim, a result owner, or
// a session here. A missing or indeterminate outcome never retries a send.
export async function runSharedTaskInference(
  receiver: Receiver,
  retained: Original,
): Promise<Exclude<Outcome, { kind: 'prepared' | 'dispatch' }>> {
  const unknown = { kind: 'unconfirmed' } as const;
  try {
    const original = structuredClone(retained);
    const { binding, intent } = original;
    const command = sharedTurnCommand(original);
    const approval = await recoverSharedAgentApproval(
      receiver,
      binding,
      intent,
      receiver.signal,
    );
    if (!approval) return { kind: 'denied', reason: 'access' };
    const advance = (
      action: SharedAdvanceRequest<SharedAgentBinding>['action'],
      current = approval.current,
    ) =>
      receiver.work.advanceShared({
        command,
        action,
        current,
        validBinding: validSharedAgentBinding,
      });
    const read = async (reference: SharedResultRef) => {
      const owner = receiver.resultAuthority(
        structuredClone(reference),
        structuredClone(binding),
        () => approval.current(binding, intent),
      );
      if (!owner) return;
      return resolveSharedTaskRoomResult(reference, {
        current() {
          if (!approval.current(binding, intent)) return;
          const value = owner.current();
          return value?.shareId === binding.shareId &&
            isDeepStrictEqual(value.scope, binding.scope) &&
            value.agentId === intent.agentId
            ? value
            : undefined;
        },
        findByProposal: (id) => owner.findByProposal(id),
      });
    };
    const placed = await advance({ kind: 'place', readPublished: read });
    if (placed.kind === 'dispatch') return unknown;
    if (placed.kind !== 'prepared') return placed;
    // Only the durable capture returned by placement is eligible for use.
    let selectedComments: string | undefined;
    let reviewCurrent = () => true;
    if (intent.review) {
      const { review } = receiver;
      const reference = intent.context.results[0];
      const selection = intent.review;
      if (!reference || !review?.current())
        return { kind: 'denied', reason: 'access' };
      const target = { reference, shareId: binding.shareId };
      selectedComments = await selectSharedAnswerReviewText(
        review.module,
        {
          ...target,
          actorId: binding.actorId,
          current: () => review.current() && approval.current(binding, intent),
          read: () => read(reference),
        },
        selection,
      );
      if (!selectedComments) return { kind: 'denied', reason: 'access' };
      reviewCurrent = () =>
        review.current() &&
        review.module.sharedCommentsStillOpen(target, selection);
    }
    const turn = modelTurn(placed, approval.instructions, selectedComments);
    if (!fitsSharedOllamaTurn(turn)) {
      const refused = await advance({
        kind: 'refuse',
        reason: 'capacity',
        authoritative: approval.current,
      });
      return refused.kind === 'refused' ? refused : unknown;
    }
    if (!approval.current(binding, intent) || !reviewCurrent())
      return { kind: 'denied', reason: 'access' };
    const installed = await receiver.localModels(receiver.signal);
    if (!approval.current(binding, intent) || !reviewCurrent())
      return { kind: 'denied', reason: 'access' };
    if (!installed.has(intent.modelId)) {
      const refused = await advance({
        kind: 'refuse',
        reason: 'unavailable',
        authoritative: approval.current,
      });
      return refused.kind === 'refused' ? refused : unknown;
    }
    const { inferenceDigest } = placed;
    const claim = await receiver.claim(
      structuredClone(command),
      inferenceDigest,
      () => approval.current(binding, intent) && reviewCurrent(),
    );
    if (!claim) return unknown;
    const { sessionId, turnId } = claim;
    if (
      !sessionId ||
      !turnId ||
      placed.history.some(
        ({ reference }) =>
          reference.sessionId === sessionId && reference.turnId === turnId,
      )
    )
      return unknown;
    const current = () =>
      claim.current() === true &&
      approval.current(binding, intent) &&
      reviewCurrent();
    const dispatched = await advance(
      { kind: 'dispatch', inferenceDigest },
      (candidate, saved) =>
        claim.current() === true &&
        approval.current(candidate, saved) &&
        reviewCurrent(),
    );
    if (
      dispatched.kind !== 'dispatch' ||
      !isDeepStrictEqual(dispatched, { ...placed, kind: 'dispatch' }) ||
      !current()
    )
      return unknown;
    claim.onDispatched?.();
    const markdown = publishedText(
      await generateSharedOllamaText({
        ...turn,
        signal: AbortSignal.any([
          receiver.signal,
          AbortSignal.timeout(300_000),
        ]),
        current,
      }),
    );
    if (!current()) return unknown;
    const reference = await claim.publish(markdown, current);
    if (
      !reference ||
      reference.sessionId !== sessionId ||
      reference.turnId !== turnId ||
      !current()
    )
      return unknown;
    const published = await read(reference);
    if (!published || published.markdown !== markdown || !current())
      return unknown;
    const settled = await advance({
      kind: 'settle',
      inferenceDigest,
      publication: { kind: 'published', reference: published.reference },
      authoritative: (candidate, saved) =>
        claim.current() === true &&
        approval.current(candidate, saved) &&
        reviewCurrent(),
    });
    return settled.kind === 'settled' ? settled : unknown;
  } catch {
    return unknown;
  }
}
