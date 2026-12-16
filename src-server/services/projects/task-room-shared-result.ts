import { createHash } from 'node:crypto';
import { isDeepStrictEqual } from 'node:util';
import type { ProjectMembershipScope } from '@kontourai/station-contracts/project-membership';
import type {
  ProjectTaskRoomRecord,
  ProjectTaskRoomScope,
} from '@kontourai/station-contracts/project-task-room';
import {
  isSharedResultRef,
  type SharedResultRef,
} from '@kontourai/station-contracts/task-room-work';
import { sharedRoomAnswerIdentity } from '../orchestration/shared-room-answer-identity.js';

export interface SharedResultBinding {
  readonly reference: SharedResultRef;
  readonly room: ProjectTaskRoomScope;
  readonly scope: ProjectMembershipScope;
  readonly shareId: string;
  readonly agentId: string;
}

export interface SharedResultReadAuthority {
  /**
   * Recheck the original reader, membership, publication and Task incarnation.
   * Only the durable shared turn can attest its thread and result reference.
   * A personal Session associated with this Task is insufficient.
   */
  current(): SharedResultBinding | undefined;
  /** The room history owner's verified lookup with this reader's grant. */
  findByProposal(
    proposalId: string,
  ): Promise<ProjectTaskRoomRecord | undefined>;
}

/** Resolve only the retained, published Markdown. Never reopen a private run. */
export async function resolveSharedTaskRoomResult(
  reference: SharedResultRef,
  authority: SharedResultReadAuthority,
): Promise<{ reference: SharedResultRef; markdown: string } | undefined> {
  try {
    if (!isSharedResultRef(reference)) return undefined;
    const expected = structuredClone(reference);
    const current = authority.current.bind(authority);
    const binding = structuredClone(current());
    if (
      !binding?.shareId ||
      !binding.agentId ||
      !isSharedResultRef(binding.reference) ||
      !isDeepStrictEqual(binding.reference, expected) ||
      !binding.scope.stationId ||
      !binding.scope.portableProjectId ||
      binding.scope.localProjectId !== expected.projectId ||
      binding.scope.localProjectSlug !== binding.room.projectSlug ||
      binding.room.taskId !== expected.taskId ||
      (binding.room.projectId !== expected.projectId &&
        binding.room.projectId !== binding.room.projectSlug)
    )
      return undefined;

    const { proposalId, deviceId, correlationId, causationId } =
      sharedRoomAnswerIdentity(expected);
    const record = await authority.findByProposal(proposalId);
    if (
      !record ||
      !isDeepStrictEqual(record.scope, binding.room) ||
      record.principal.kind !== 'agent' ||
      record.principal.agentId !== binding.agentId ||
      record.principal.deviceId !== deviceId ||
      record.correlationId !== correlationId ||
      record.causationId !== causationId ||
      record.envelope.proposal.proposalId !== proposalId ||
      record.envelope.seq !== expected.sequence ||
      // The append receipt hashes the write intent. History identifies
      // the sequenced channel proposal, which has a different digest.
      record.envelope.proposalDigest !== expected.proposalDigest ||
      record.body.kind !== 'human-message'
    )
      return undefined;

    const markdown = record.body.text;
    if (
      createHash('sha256').update(markdown, 'utf8').digest('hex') !==
        expected.contentDigest ||
      !isDeepStrictEqual(binding, current())
    )
      return undefined;
    return { reference: expected, markdown };
  } catch {
    // Failure to verify a publication and absence of that result look alike.
    return undefined;
  }
}
