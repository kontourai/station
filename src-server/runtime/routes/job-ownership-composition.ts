/**
 * What the scheduler is told about whose Station this is (`job-owner-hold.ts`).
 */
import {
  type OwnerWhileAloneFacts,
  ownerWhileAlone,
} from '../../services/access/owner-while-alone.js';
import { LOCAL_OPERATOR_PRINCIPAL_ID } from '../../services/identity/principal-resolver.js';
import type { JobOwnership } from '../../services/scheduling/job-owner-hold.js';

export function composeJobOwnership(
  deps: OwnerWhileAloneFacts & {
    /** Whether nobody has said yet whose a recorded id is. */
    readonly pairing: { isOpenPrincipalId(principalId: string): boolean };
    /** A hosted Station has tenants, not one owner. */
    readonly hosted: boolean;
    isOperatorOwnerId(principalId: string): boolean;
  },
): JobOwnership | undefined {
  if (deps.hosted) return undefined;
  const owner = ownerWhileAlone(deps);
  return {
    owner: { userId: LOCAL_OPERATOR_PRINCIPAL_ID },
    isOwner: (creatorId) => deps.isOperatorOwnerId(creatorId),
    isAsked: (creatorId) => deps.pairing.isOpenPrincipalId(creatorId),
    othersHere: () => !owner.alone(),
    mayBeOwners: owner.mayBeOwners,
    othersEver: () => !owner.aloneSoFar(),
  };
}

/** The Agent a chat runs, by its public id, from its first recorded start. */
export function agentOfConversationReader(orchestration: {
  currentConversationSessionId(conversationId: string): string;
  firstStartedMetadataOfThread(
    threadId: string,
  ): Readonly<Record<string, unknown>> | undefined;
}): (conversationId: string) => Promise<string | undefined> {
  return async (conversationId) => {
    const started = orchestration.firstStartedMetadataOfThread(
      orchestration.currentConversationSessionId(conversationId),
    );
    const agent = started?.agentSlug;
    return typeof agent === 'string' && agent ? agent : undefined;
  };
}
