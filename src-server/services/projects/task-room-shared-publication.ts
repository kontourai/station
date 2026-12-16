import { isDeepStrictEqual } from 'node:util';
import type { SharedResultRef } from '@kontourai/station-contracts/task-room-work';
import type { EventStore } from '../orchestration/event-store.js';
import type { ProjectTaskRoomRuntime } from '../orchestration/project-task-room-runtime.js';
import { sharedRoomAnswerIdentity } from '../orchestration/shared-room-answer-identity.js';
import type { SharedAgentBinding } from './task-room-shared-admission.js';
import type { SharedResultReadAuthority } from './task-room-shared-result.js';

/**
 * The journal selects the publication. The EventStore independently binds the
 * producing turn. A later reader supplies their own live permission, never the
 * original author's account or an unrelated personal Session.
 */
export function sharedPublicationReader(
  events: Pick<EventStore, 'readSharedTaskRoomTurn'>,
  room: Pick<ProjectTaskRoomRuntime, 'readSharedAnswer'>,
) {
  return (
    input: SharedResultRef,
    binding: SharedAgentBinding,
    live: () => boolean,
  ): SharedResultReadAuthority | undefined => {
    if (!live()) return;
    const reference = structuredClone(input);
    const { scope, shareId } = structuredClone(binding);
    const {
      sessionId,
      turnId,
      projectId,
      taskId,
      taskCreatedAt,
      conversationId,
      originSessionId,
    } = reference;
    const turn = events.readSharedTaskRoomTurn(sessionId, turnId);
    if (
      !turn ||
      turn.sessionId !== sessionId ||
      turn.turnId !== turnId ||
      sessionId !== originSessionId ||
      turn.shareId !== shareId ||
      !isDeepStrictEqual(turn.thread, {
        projectId,
        taskId,
        taskCreatedAt,
        conversationId,
        originSessionId,
      }) ||
      !isDeepStrictEqual(turn.thread, binding.thread) ||
      turn.agentId !== binding.agent.subject ||
      turn.modelId !== binding.modelId ||
      !isDeepStrictEqual(turn.agent, binding.agent) ||
      !isDeepStrictEqual(turn.compute, binding.compute) ||
      turn.computeDigest !== binding.computeDigest ||
      turn.definitionFingerprint !== binding.definitionFingerprint
    )
      return;
    const { proposalId } = sharedRoomAnswerIdentity(turn);
    const current = () =>
      live() &&
      isDeepStrictEqual(events.readSharedTaskRoomTurn(sessionId, turnId), turn);
    return {
      current: () =>
        current()
          ? {
              reference,
              scope,
              shareId,
              agentId: turn.agentId,
              room: {
                projectId: turn.roomProjectId,
                projectSlug: scope.localProjectSlug,
                taskId,
              },
            }
          : undefined,
      async findByProposal(id) {
        if (id !== proposalId || !current()) return;
        const answer = await room.readSharedAnswer(turn, current);
        return current() ? answer : undefined;
      },
    };
  };
}
