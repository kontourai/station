import type { OrchestrationSessionSummary } from '@kontourai/station-contracts/orchestration';
import { BranchesLeft } from '../../components/chat-dock/BranchesLeft';
import { useSessionWorktreeFacts } from '../../components/chat-dock/useSessionWorktree';
import { worktreePreservationLabel } from '../../utils/worktree-preservation';

const useEndedCopy = (session: OrchestrationSessionSummary) =>
  useSessionWorktreeFacts(session.threadId, {
    endedAt:
      session.lifecycleChangedAt ?? session.lastEventAt ?? session.updatedAt,
  }).data;

/** The branches an ended delegate's copy left, each with its changes. */
export function DelegateBranches({
  session,
}: {
  session: OrchestrationSessionSummary;
}) {
  const { branchesLeft: branches, moreBranchesLeft } =
    useEndedCopy(session)?.settlement?.evidence ?? {};
  return branches?.length ? (
    <div className="agents-pane__branches">
      <BranchesLeft
        conversationId={session.threadId}
        branches={branches}
        more={moreBranchesLeft}
      />
    </div>
  ) : null;
}

/**
 * An ended delegate whose own copy Station kept. The chat that handed the
 * work out says why, because no other chat of the person's shows the copy.
 */
export function DelegateKeptWork({
  session,
}: {
  session: OrchestrationSessionSummary;
}) {
  const { preserved, settlement } = useEndedCopy(session) ?? {};
  if (!preserved || settlement?.state === 'settled') return null;
  return (
    <span className="agents-pane__result">
      {worktreePreservationLabel(preserved)}
    </span>
  );
}
