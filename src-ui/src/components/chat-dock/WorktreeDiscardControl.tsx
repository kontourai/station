import type { WorktreeDiscardInspection } from '@kontourai/station-contracts/workspace-isolation';
import { ChatHttpError } from '@kontourai/station-sdk/client';
import { discardRefusalMessage } from '@kontourai/station-sdk/worktree-settlement';
import { useState } from 'react';
import { userFacingErrorMessage } from '../../utils/errorText';
import { Button } from '../Button';
import { LoadingDots } from '../LoadingDots';
import { ConfirmModal } from '../modals/ConfirmModal';
import { useSessionWorktreeDiscard } from './useSessionWorktreeDiscard';
import './WorktreeDiscardControl.css';

type LeaveFolderInspection = Extract<
  WorktreeDiscardInspection,
  { state: 'folder-not-worktree' }
>;

function describePath(inspection: LeaveFolderInspection): string {
  if (inspection.checkout === 'other-branch')
    return 'This chat’s folder is on another branch.';
  if (inspection.checkout === 'detached')
    return 'This chat’s folder has no branch checked out.';
  if (inspection.pathKind === 'file-or-link')
    return 'A file or link is at this chat’s worktree path.';
  if (inspection.leftByDiscard) return 'Part of the folder is still on disk.';
  return 'Something else is at this chat’s worktree path.';
}

function describeLeaveFolder(inspection: LeaveFolderInspection): string {
  const path =
    inspection.pathKind === 'file-or-link' ? 'the file or link' : 'the folder';
  const record = inspection.pathListed ? ' and Git’s worktree record' : '';
  return inspection.head
    ? `Station removes this chat’s branch and leaves ${path}${record}. The chat cannot continue afterwards.`
    : `The branch is already gone. Station leaves ${path}${record} and finishes the discard.`;
}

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
    ('locked' in inspection && inspection.locked) ||
    ('containsSubmodules' in inspection && inspection.containsSubmodules) ||
    inspection.turnRunning ||
    inspection.branchCheckedOutElsewhere
  )
    return { lines: [], blocked: true };
  if (inspection.state === 'missing' && inspection.nothingLeftToDiscard)
    return { lines: [], blocked: !inspection.canClearRecord };
  if (inspection.state === 'missing')
    return inspection.folderMissing || missingHead
      ? {
          lines: [
            'The folder is already gone. Station cannot tell whether it held uncommitted changes.',
          ],
          blocked: !missingHead,
        }
      : { lines: [], blocked: true };
  const present = inspection.state === 'present' ? inspection : undefined;
  const lines = [
    ...(present?.uncommittedChanges ? ['Changes that are not committed'] : []),
    ...(inspection.commitsNotOnBase === true
      ? [`Commits that are not on ${inspection.baseBranch}`]
      : inspection.commitsNotOnBase === null
        ? ['Commits on this branch, which has no base branch to compare with']
        : []),
    ...(present && present.ignoredFiles > 0
      ? [
          `${present.ignoredFiles} ${present.ignoredFiles === 1 ? 'file' : 'files'} Git ignores, such as build output and local settings`,
        ]
      : []),
  ];
  return {
    lines:
      lines.length > 0 || !present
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
  const { inspection, discard, forget } = useSessionWorktreeDiscard(
    conversationId,
    deciding,
  );
  const read = inspection.data?.inspection;
  const present = read?.state === 'present' ? read : undefined;
  const otherFolder = read?.state === 'folder-not-worktree' ? read : undefined;
  const clearRecord = read?.state === 'missing' && read.canClearRecord === true;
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
  const refusalMessage = discardRefusalMessage(discard.error);
  const mustReopen =
    refusalMessage !== undefined &&
    discard.error instanceof ChatHttpError &&
    [
      'branch-moved',
      'worktree-replaced',
      'folder-is-worktree',
      'worktree-path-returned',
      'discard-not-empty',
    ].includes(discard.error.code ?? '');
  const genericBlocked = losses.blocked
    ? inspection.isPending
      ? 'Station is checking what this discard would remove.'
      : 'Station cannot discard this worktree right now.'
    : undefined;
  const close = () => {
    setDeciding(false);
    forget();
  };
  const dialogMessage =
    blockedDetail ??
    (read?.state === 'missing' && read.nothingLeftToDiscard
      ? 'The folder and its branch are already gone. There is nothing left to discard.'
      : (genericBlocked ??
        (otherFolder
          ? describeLeaveFolder(otherFolder)
          : missing
            ? 'Discarding can remove commits that exist only on this branch. The chat cannot continue afterwards.'
            : 'Station removes this chat’s folder and branch. The chat cannot continue afterwards.')));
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
        title={
          otherFolder
            ? otherFolder.head
              ? 'Discard this chat’s branch?'
              : 'Finish this discard?'
            : clearRecord
              ? 'Clear this worktree record?'
              : 'Discard this chat’s worktree?'
        }
        message={dialogMessage === refusalMessage ? '' : dialogMessage}
        details={
          inspection.isPending ? (
            <LoadingDots />
          ) : inspection.isError ? (
            <p className="editor-error">
              {userFacingErrorMessage(inspection.error)}
            </p>
          ) : (
            <>
              {otherFolder && !losses.blocked && !mustReopen && (
                <p>{describePath(otherFolder)}</p>
              )}
              {otherFolder || read?.state === 'left-behind' ? (
                <p className="worktree-discard__left-behind">
                  <bdi dir="ltr">{path}</bdi>
                </p>
              ) : null}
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
            </>
          )
        }
        confirmLabel={
          clearRecord
            ? 'Clear record'
            : otherFolder
              ? otherFolder.head
                ? 'Leave folder, discard branch'
                : 'Leave folder and finish'
              : present?.uncommittedChanges && !losses.blocked
                ? 'Discard worktree and changes'
                : 'Discard worktree'
        }
        confirmDisabled={losses.blocked || mustReopen}
        pending={discard.isPending}
        error={
          discard.error
            ? (refusalMessage ?? userFacingErrorMessage(discard.error))
            : null
        }
        onCancel={close}
        onConfirm={() =>
          discard.mutate(
            clearRecord
              ? { expectedAbsent: true }
              : otherFolder
                ? {
                    leaveFolder: true,
                    expectedHead: otherFolder.head ?? undefined,
                  }
                : {
                    expectedHead: present?.head ?? missingHead,
                    ...(present?.uncommittedChanges
                      ? { acceptUncommittedLoss: true }
                      : {}),
                  },
            { onSuccess: close },
          )
        }
      />
    </>
  );
}
