import type { WorktreeDiscardInspection } from '@kontourai/station-contracts/workspace-isolation';
import { discardRefusalMessage } from '@kontourai/station-sdk/worktree-settlement';
import { useState } from 'react';
import { userFacingErrorMessage } from '../../utils/errorText';
import { Button } from '../Button';
import { LoadingDots } from '../LoadingDots';
import { ConfirmModal } from '../modals/ConfirmModal';
import { useSessionWorktree } from './useSessionWorktree';
import './WorktreeDiscardControl.css';

/**
 * What a discard loses, and whether it can go ahead.
 */
function discardLosses(
  inspection: WorktreeDiscardInspection | undefined,
  missingHead: string | undefined,
): {
  lines: string[];
  blocked: boolean;
} {
  if (!inspection) return { lines: [], blocked: true };
  if (
    inspection.state === 'left-behind' ||
    inspection.state === 'different-checkout'
  )
    return { lines: [], blocked: true };
  if (inspection.state === 'unreadable')
    return { lines: [inspection.detail], blocked: true };
  if (
    inspection.blockedDetail ||
    inspection.locked ||
    inspection.containsSubmodules ||
    inspection.turnRunning ||
    inspection.branchCheckedOutElsewhere
  )
    return { lines: [], blocked: true };
  if (inspection.state === 'missing' && inspection.nothingLeftToDiscard)
    return { lines: [], blocked: true };
  if (inspection.state === 'missing')
    return inspection.folderMissing || missingHead
      ? {
          lines: [
            'The folder is already gone. Station cannot tell whether it held uncommitted changes.',
          ],
          blocked: !missingHead,
        }
      : { lines: [], blocked: true };
  const lines = [
    ...(inspection.uncommittedChanges
      ? ['Changes that are not committed']
      : []),
    ...(inspection.commitsNotOnBase === true
      ? [`Commits that are not on ${inspection.baseBranch}`]
      : inspection.commitsNotOnBase === null
        ? ['Commits on this branch, which has no base branch to compare with']
        : []),
    ...(inspection.ignoredFiles > 0
      ? [
          `${inspection.ignoredFiles} ${inspection.ignoredFiles === 1 ? 'file' : 'files'} Git ignores, such as build output and local settings`,
        ]
      : []),
  ];
  return {
    lines:
      lines.length > 0
        ? lines
        : [
            `Nothing is lost: ${inspection.baseBranch ? `every commit is on ${inspection.baseBranch}` : 'the branch has no commits of its own'}, and the folder holds nothing else.`,
          ],
    blocked: false,
  };
}

export function WorktreeDiscardControl({
  conversationId,
  path,
  triggerLabel = 'Discard worktree',
}: {
  conversationId: string;
  path: string;
  triggerLabel?: string;
}) {
  const [deciding, setDeciding] = useState(false);
  const { inspection, discard, forget } = useSessionWorktree(
    conversationId,
    deciding,
  );
  const read = inspection.data?.inspection;
  const present = read?.state === 'present' ? read : undefined;
  const missingHead = read?.state === 'missing' ? read.head : undefined;
  const losses = discardLosses(read, missingHead);
  const missing =
    read?.state === 'missing' && (read.folderMissing || missingHead);
  const blockedDetail =
    read && 'blockedDetail' in read ? read.blockedDetail : undefined;
  const lockReason =
    read?.state === 'present' || read?.state === 'missing'
      ? read.lockReason
      : undefined;
  const genericBlocked = losses.blocked
    ? inspection.isPending
      ? 'Station is checking what this discard would remove.'
      : 'Station cannot discard this worktree right now.'
    : undefined;
  const close = () => {
    setDeciding(false);
    forget();
  };
  return (
    <>
      <Button
        variant="ghost"
        className="worktree-discard__actions-trigger"
        aria-label={triggerLabel}
        onClick={() => setDeciding(true)}
      >
        Discard
      </Button>
      <ConfirmModal
        isOpen={deciding}
        variant="danger"
        title="Discard this chat’s worktree?"
        message={
          blockedDetail ??
          (read?.state === 'missing' && read.nothingLeftToDiscard
            ? 'The folder and its branch are already gone. There is nothing left to discard.'
            : (genericBlocked ??
              (missing
                ? 'Discarding can remove commits that exist only on this branch. The chat cannot continue afterwards.'
                : 'Station removes this chat’s folder and branch. The chat cannot continue afterwards.')))
        }
        details={
          inspection.isPending ? (
            <LoadingDots />
          ) : inspection.isError ? (
            <p className="editor-error">
              {userFacingErrorMessage(inspection.error)}
            </p>
          ) : (
            <>
              {losses.lines.length > 0 ? (
                <ul className="worktree-discard__losses">
                  {losses.lines.map((line) => (
                    <li key={line}>{line}</li>
                  ))}
                </ul>
              ) : null}
              {lockReason ? (
                <dl className="worktree-discard__lock-reason">
                  <dt>Lock reason</dt>
                  <dd>
                    <bdi>{lockReason}</bdi>
                  </dd>
                </dl>
              ) : null}
              {read?.state === 'left-behind' ? (
                <p className="worktree-discard__left-behind">
                  <bdi dir="ltr">{path}</bdi>
                </p>
              ) : null}
            </>
          )
        }
        confirmLabel={
          present?.uncommittedChanges && !losses.blocked
            ? 'Discard worktree and changes'
            : 'Discard worktree'
        }
        confirmDisabled={losses.blocked}
        pending={discard.isPending}
        error={
          discard.error
            ? (discardRefusalMessage(discard.error) ??
              userFacingErrorMessage(discard.error))
            : null
        }
        onCancel={close}
        onConfirm={() =>
          discard.mutate(
            {
              expectedHead: present?.head ?? missingHead,
              acceptUncommittedLoss: present?.uncommittedChanges,
            },
            { onSuccess: close },
          )
        }
      />
    </>
  );
}
